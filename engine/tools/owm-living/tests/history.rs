//! The rule everything rests on: a store that took changes is equal, byte by byte, to one built from
//! nothing. Random edits, of the kinds that are hard: nodes shared by ways, moved, untagged, deleted while a
//! way still has them, ways that come before their nodes, relations of relations.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use owm_living::apply::apply;
use owm_living::build::build_from;
use owm_living::cell::World;
use owm_living::draw::{MAX_ZOOM, Reader};
use owm_living::far;
use owm_living::kv::{Key, Section};
use owm_living::model::{Kind, Member, Node, ObjId, Object, Pos, Relation, Tags, Way};
use owm_living::osc::Change;
use owm_living::parts::parts;
use owm_living::pbf::Header;
use owm_living::places;
use owm_living::region::{Picked, Region};
use owm_living::store::{Store, compare};
use owm_living::tile::TileId;
use owm_living::tiles;

/// Tags that are drawn, for the edits that are about the map.
const NODES: [&[(&str, &str)]; 5] = [
    &[("amenity", "restaurant"), ("name", "Zur Post")],
    &[("place", "village"), ("name", "Dorf"), ("population", "900")],
    &[("shop", "bakery"), ("name", "Bäcker")],
    &[("railway", "station"), ("name", "Bahnhof")],
    &[("addr:housenumber", "7"), ("addr:street", "Weg")],
];
const WAYS: [&[(&str, &str)]; 11] = [
    &[("highway", "residential"), ("name", "Weg")],
    &[("highway", "residential"), ("name", "Gasse")],
    &[("highway", "motorway"), ("ref", "A 1")],
    &[("highway", "motorway_link")],
    &[("building", "yes")],
    &[("building", "yes"), ("addr:housenumber", "7"), ("addr:street", "Weg")],
    &[("landuse", "forest"), ("name", "Wald")],
    &[("natural", "water"), ("name", "See")],
    &[("waterway", "river"), ("name", "Bach")],
    &[("highway", "pedestrian"), ("area", "yes")],
    &[("amenity", "school"), ("name", "Schule")],
];
const RELATIONS: [&[(&str, &str)]; 7] = [
    &[("type", "multipolygon"), ("landuse", "forest")],
    &[("type", "multipolygon"), ("natural", "water"), ("name", "See")],
    &[("type", "multipolygon"), ("building", "yes")],
    &[("type", "boundary"), ("boundary", "administrative"), ("admin_level", "4")],
    &[("type", "boundary"), ("boundary", "administrative"), ("admin_level", "8")],
    &[("type", "boundary"), ("boundary", "national_park"), ("name", "Park")],
    &[("type", "route"), ("route", "road"), ("network", "e-road"), ("ref", "E 25")],
];

/// `map`: things that are drawn, all in one place. Otherwise they are of any size.
struct Random {
    state: u64,
    map: bool,
}

impl Random {
    fn below(&mut self, max: u64) -> u64 {
        // splitmix64: the same edits on every run
        self.state = self.state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.state;
        z = (z ^ z >> 30).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ z >> 27).wrapping_mul(0x94d0_49bb_1331_11eb);
        (z ^ z >> 31) % max
    }

    fn tags(&mut self, kind: Kind) -> Tags {
        if self.map {
            let list: &[&[(&str, &str)]] = match kind {
                Kind::Node => &NODES,
                Kind::Way => &WAYS,
                Kind::Relation => &RELATIONS,
            };
            // half of the nodes and some of the ways only are there for others
            let none = [list.len() as u64, 3, 0][kind as usize % 3];
            let tags = list.get(self.below(list.len() as u64 + none) as usize).copied().unwrap_or(&[]);
            return Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
        }
        let n = [0, 0, 1, 2][self.below(4) as usize];
        Tags::new((0..n).map(|_| (format!("k{}", self.below(4)), format!("v{}", self.below(4)))).collect())
    }

    /// Mostly close together, sometimes far away: ways of every size. On the map nodes 1–20, 21–40 and 41–60 are
    /// three places some tiles apart, so that a relation can have parts that don't see each other.
    fn pos(&mut self, id: i64) -> Pos {
        if self.map {
            let spread = [5_000, 20_000, 20_000, 200_000][self.below(4) as usize];
            let mut at = || self.below(spread) as i32 - spread as i32 / 2;
            return Pos { lon: 61_000_000 + (id as i32 - 1) / 20 * 400_000 + at(), lat: 496_000_000 + at() };
        }
        let spread = [20_000, 20_000, 2_000_000, 1_700_000_000][self.below(4) as usize];
        let mut at = || self.below(spread) as i32 - spread as i32 / 2;
        Pos { lon: 61_000_000 + at(), lat: at() / 2 }
    }

    fn object(&mut self) -> Object {
        let version = 1 + self.below(5) as u32;
        match self.below(6) {
            0..3 => {
                let id = 1 + self.below(60) as i64;
                Object::Node(Node { id, version, pos: self.pos(id), tags: self.tags(Kind::Node) })
            }
            3..5 => {
                let first = 1 + self.below(60) as i64;
                let mut nodes: Vec<(i64, Option<Pos>)> =
                    (0..self.below(6)).map(|i| (first + (i * self.below(3)) as i64, None)).collect();
                if self.map && self.below(2) == 0 {
                    nodes.extend(nodes.first().copied());
                }
                let tags = self.tags(Kind::Way);
                Object::Way(Way { id: 1 + self.below(25) as i64 * 700, version, tags, nodes })
            }
            _ => {
                let members = (0..self.below(5))
                    .map(|_| Member {
                        object: self.id(),
                        role: ["outer", "inner", ""][self.below(3) as usize].to_owned(),
                    })
                    .collect();
                let id = 1 + self.below(10) as i64 * 30;
                Object::Relation(Relation { id, version, tags: self.tags(Kind::Relation), members })
            }
        }
    }

    /// Most edits change one small thing about something that is there.
    fn small_edit(&mut self, state: &BTreeMap<ObjId, Object>) -> Option<Object> {
        let at = self.below(state.len().max(1) as u64) as usize;
        let mut object = state.values().nth(at)?.clone();
        match &mut object {
            Object::Node(node) => node.pos = self.pos(node.id),
            Object::Way(way) if way.nodes.len() > 1 => {
                let at = self.below(way.nodes.len() as u64 - 1) as usize;
                let closed = way.nodes.first() == way.nodes.last();
                let node = (1 + self.below(60) as i64, None);
                match self.below(6) {
                    0 => way.nodes.insert(at + 1, node),
                    // there and back again: mappers leave such spikes
                    1 | 2 => drop(way.nodes.splice(at..at, [way.nodes[at], node])),
                    3 if at > 0 => drop(way.nodes.remove(at)),
                    4 => way.nodes.reverse(),
                    // the same ring from another node on
                    5 if closed => {
                        way.nodes.pop();
                        way.nodes.rotate_left(at);
                        way.nodes.push(way.nodes[0]);
                    }
                    // a spike goes away, if there is one
                    _ => {
                        let spike = way.nodes.windows(3).position(|n| n[0] == n[2]);
                        spike.into_iter().for_each(|at| drop(way.nodes.drain(at..at + 2)));
                    }
                }
            }
            Object::Way(way) => way.tags = self.tags(Kind::Way),
            Object::Relation(relation) => match self.below(4) {
                0 => relation.tags = self.tags(Kind::Relation),
                1 if relation.members.len() > 1 => relation.members.rotate_left(1),
                2 => drop(relation.members.pop()),
                _ => {
                    let object = ObjId { kind: Kind::Way, id: 1 + self.below(25) as i64 * 700 };
                    relation.members.push(Member { object, role: "outer".to_owned() });
                }
            },
        }
        Some(object)
    }

    fn id(&mut self) -> ObjId {
        match self.below(3) {
            0 => ObjId { kind: Kind::Node, id: 1 + self.below(60) as i64 },
            1 => ObjId { kind: Kind::Way, id: 1 + self.below(25) as i64 * 700 },
            _ => ObjId { kind: Kind::Relation, id: 1 + self.below(10) as i64 * 30 },
        }
    }
}

fn dir_of(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!("owm-living-{}-{name}", std::process::id()))
}

/// The same, empty.
fn dir(name: String) -> PathBuf {
    let dir = dir_of(&name);
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

/// All of them.
const MIN_ZOOM: u8 = 0;

/// So little memory that a build puts everything into files that it can.
const LITTLE: usize = 1 << 12;

/// A store of `state`, built from nothing.
fn rebuilt(state: &BTreeMap<ObjId, Object>, name: String, map: bool) -> Store {
    let read = |wanted: &[Kind], each: &mut dyn FnMut(Object)| {
        state.values().filter(|o| wanted.contains(&o.id().kind)).for_each(|o| each(o.clone()));
        Ok(Header::default())
    };
    let dir = dir(name);
    let mut store = Store { kv: build_from(read, &dir, LITTLE).unwrap() };
    places::build(&mut store).unwrap();
    if map {
        far::build(&mut store, tiles::context(), LITTLE).unwrap();
        tiles::build(&mut store, None, MIN_ZOOM..=MAX_ZOOM, LITTLE).unwrap();
    }
    store
}

/// Random edits, and after each batch of them the comparison with a rebuild.
fn compare_histories(seeds: std::ops::Range<u64>, map: bool) {
    let (mut drawn, mut changed) = (0, 0);
    for seed in seeds {
        let mut random = Random { state: seed, map };
        let mut state: BTreeMap<ObjId, Object> = BTreeMap::new();
        let at = dir(format!("history-{map}-{seed}"));
        let mut store = Store::open(&at).unwrap();
        for step in 0..if map { 40 } else { 12 } {
            let mut changes = Vec::new();
            // after a large batch alone ones: in a crowd one that is missed isn't noticed
            let most = if map && step % 10 > 0 { 1 } else { 30 };
            for _ in 0..1 + random.below(most) {
                if random.below(4) == 0 {
                    let id = random.id();
                    state.remove(&id);
                    changes.push(Change::Delete(id));
                } else {
                    let small = if map && random.below(2) == 0 { random.small_edit(&state) } else { None };
                    let object = small.unwrap_or_else(|| random.object());
                    state.insert(object.id(), object.clone());
                    changes.push(Change::Set(object));
                }
            }
            // in parts, as `follow::take` takes a long list
            let part = 1 + random.below(20) as usize;
            let mut take = |store: &mut Store, memory: usize| {
                let mut touched = BTreeSet::new();
                for part in changes.chunks(part) {
                    let delta = apply(store, part.to_vec()).unwrap();
                    places::update(store, &delta).unwrap();
                    if map {
                        touched.append(&mut tiles::touched(store, &delta).unwrap());
                    }
                    store.kv.relieve(memory).unwrap();
                }
                if map {
                    let result = tiles::update(store, None, touched, MIN_ZOOM, memory).unwrap();
                    drawn += result.tiles;
                    changed += result.changed;
                }
            };
            if !map {
                // it stops before the commit: nothing of it is there, and it can be taken again
                let was = store.kv.keys();
                take(&mut store, LITTLE);
                store = Store::open(&at).unwrap();
                assert!(store.kv.keys() == was, "seed {seed}, step {step}: half a change is there");
            }
            take(&mut store, if step % 2 == 0 { LITTLE } else { usize::MAX });
            store.kv.commit().unwrap();
            if !map {
                // the same changes a second time are none
                take(&mut store, usize::MAX);
                let written = store.kv.commit().unwrap().0;
                assert_eq!(written, 0, "seed {seed}, step {step}: taken twice");
            }
            let clean = rebuilt(&state, format!("clean-{map}-{seed}"), map);
            let result = compare(&store, &clean).unwrap();
            let tile = |k: &Key| (k.0 == Section::Tiles).then(|| TileId::from_number(k.1));
            let tiles: Vec<_> = result.different.iter().filter_map(tile).collect();
            assert!(
                result.different.is_empty(),
                "seed {seed}, step {step}: {:?} {tiles:?}",
                result.different
            );
        }
        let _ = std::fs::remove_dir_all(at);
        let _ = std::fs::remove_dir_all(dir(format!("clean-{map}-{seed}")));
    }
    // drawing everything again would pass too
    println!("{drawn} tiles drawn, {changed} of them differ");
    assert!(!map || changed * 2 > drawn, "{drawn} tiles drawn, only {changed} differ");
}

#[test]
fn any_history_ends_in_the_same_store_as_a_rebuild() {
    compare_histories(0..40, false);
}

#[test]
fn any_history_ends_in_the_same_tiles_as_a_rebuild() {
    compare_histories(100..200, true);
}

/// Two states of the map one after the other, and the comparison with a rebuild of the second.
fn compare_states(name: &str, old: &[Object], new: &[Object]) {
    let dir = dir(name.to_owned());
    let mut store = Store::open(&dir).unwrap();
    for objects in [old, new] {
        let delta = apply(&mut store, objects.iter().cloned().map(Change::Set).collect()).unwrap();
        places::update(&mut store, &delta).unwrap();
        let touched = tiles::touched(&mut store, &delta).unwrap();
        tiles::update(&mut store, None, touched, MIN_ZOOM, usize::MAX).unwrap();
        store.kv.commit().unwrap();
    }
    let state = old.iter().chain(new).map(|o| (o.id(), o.clone())).collect();
    let result = compare(&store, &rebuilt(&state, format!("{name}-clean"), true)).unwrap();
    assert!(result.different.is_empty(), "{name}: {} blocks differ", result.different.len());
}

#[test]
fn a_region_takes_minutes_one_by_one_or_all_together() {
    // a third of the random nodes are outside of it
    let square = "square\n1\n -170 -85\n 6.1 -85\n 6.1 85\n -170 85\nEND\nEND\n";
    let region = Region::parse(square).unwrap();
    let (mut taken, mut all) = (0, 0);
    for seed in 0..60 {
        let mut random = Random { state: 7000 + seed, map: false };
        let mut stores = [1, 4, 12].map(|n| (n, Store::open(&dir(format!("minutes-{seed}-{n}"))).unwrap()));
        let minutes: Vec<Vec<Change>> = (0..12)
            .map(|_| {
                let mut change = |_| match random.below(4) {
                    0 => Change::Delete(random.id()),
                    _ => Change::Set(random.object()),
                };
                (0..8).map(&mut change).collect()
            })
            .collect();
        for (n, store) in &mut stores {
            for together in minutes.chunks(*n) {
                let mut picked = Picked::new(store, &region);
                together.iter().for_each(|minute| picked.add(minute.clone()).unwrap());
                let changes = picked.finish();
                (taken, all) = (taken + changes.len(), all + together.iter().map(Vec::len).sum::<usize>());
                for part in parts(store, changes, LITTLE).unwrap() {
                    let delta = apply(store, part).unwrap();
                    places::update(store, &delta).unwrap();
                }
                store.kv.commit().unwrap();
            }
        }
        let [(_, one), (n, four), (m, twelve)] = &stores;
        for (n, other) in [(n, four), (m, twelve)] {
            let result = compare(one, other).unwrap();
            assert!(result.different.is_empty(), "seed {seed}, {n} together: {:?}", result.different);
        }
        stores.iter().for_each(|(n, _)| drop(std::fs::remove_dir_all(dir(format!("minutes-{seed}-{n}")))));
    }
    // it picks, and not nothing
    assert!(taken * 5 > all && taken * 5 < all * 4, "{taken} of {all}");
}

fn tags(list: &[(&str, &str)]) -> Tags {
    Tags::new(list.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
}

fn node(id: i64, lon: i32, lat: i32) -> Object {
    let pos = Pos { lon: 61_000_000 + lon, lat: 496_000_000 + lat };
    Object::Node(Node { id, version: 1, pos, tags: Tags::default() })
}

fn way(id: i64, list: &[(&str, &str)], nodes: &[i64]) -> Object {
    Object::Way(Way { id, version: 1, tags: tags(list), nodes: nodes.iter().map(|n| (*n, None)).collect() })
}

/// The same for one way, around nine nodes that are close together.
fn compare_ways(name: &str, list: &[(&str, &str)], old: &[i64], new: &[i64]) {
    let mut before: Vec<Object> =
        (1..=9).map(|n| node(n, (n * 7919 % 97) as i32 * 200, (n * 3571 % 89) as i32 * 150)).collect();
    before.push(way(1, list, old));
    compare_states(name, &before, &[way(1, list, new)]);
}

const FOREST: &[(&str, &str)] = &[("landuse", "forest")];

/// A forest whose edges are these ways.
fn forest_of(ways: &[i64]) -> Object {
    let member = |id: &i64| Member { object: ObjId { kind: Kind::Way, id: *id }, role: String::new() };
    let tags = tags(&[("type", "multipolygon"), ("landuse", "forest")]);
    Object::Relation(Relation { id: 1, version: 1, tags, members: ways.iter().map(member).collect() })
}

#[test]
fn a_spike_that_goes_away_is_a_change() {
    // seen in Luxembourg, way 457990378 in December 2026: there and back again
    for list in [FOREST, &[("highway", "residential")]] {
        compare_ways("spike", list, &[1, 2, 3, 4, 3, 5, 1], &[1, 2, 3, 5, 1]);
        compare_ways("new-spike", list, &[1, 2, 3, 5, 1], &[1, 2, 3, 4, 3, 5, 1]);
    }
}

#[test]
fn the_same_edges_in_another_order_are_a_change() {
    // two loops that meet in node 1, the second one the other way round
    let loops =
        [&[1, 2, 3, 1, 4, 5, 1][..], &[1, 2, 3, 1, 5, 4, 1], &[1, 4, 5, 1, 2, 3, 1], &[3, 1, 4, 5, 1, 2, 3]];
    // the same with an edge between them that is there twice, and a line that has one three times
    let bridge = [&[1, 2, 3, 4, 2, 1, 5, 6, 1][..], &[1, 2, 4, 3, 2, 1, 5, 6, 1]];
    let often = [&[3, 1, 2, 4, 1, 2, 5, 1, 2, 6][..], &[3, 1, 2, 5, 1, 2, 4, 1, 2, 6]];
    for list in [FOREST, &[("highway", "residential")]] {
        for group in [&loops[..], &bridge, &often] {
            for new in &group[1..] {
                compare_ways("loops", list, group[0], new);
            }
        }
    }
}

#[test]
fn an_area_that_turns_round_looks_the_same() {
    // seen in Czechia, way 291485388 in December 2026: its outline was drawn the other way round and got a new corner
    // elsewhere. A tile that has only old edges isn't drawn again, so an edge has to be cut at the same point in both
    // directions. Here 199 edges go through the border of two tiles: a wrong rounding shows at one cut of thirty
    let mut old: Vec<Object> = (0..200)
        .map(|n| node(10 + n as i64, if n % 2 == 0 { 50_000 + n * 37 } else { 115_000 - n * 53 }, n * 2_111))
        .collect();
    old.extend([node(1, 0, 425_000), node(2, 0, -3_000), node(3, -4_000, 200_000)]);
    let ring: Vec<i64> = (10..210).chain([1, 2, 10]).collect();
    let back: Vec<i64> = ring.iter().rev().copied().collect();
    let changed: Vec<i64> = back.iter().flat_map(|n| if *n == 2 { vec![2, 3] } else { vec![*n] }).collect();
    old.push(way(1, FOREST, &ring));
    compare_states("turned-round", &old, &[way(1, FOREST, &back)]);
    compare_states("turned-round-and-changed", &old, &[way(1, FOREST, &changed)]);
}

#[test]
fn a_road_has_a_gap_where_a_point_isnt_known() {
    // about 700 m to the east each: tiles of zoom 15 are 0.8 km wide here
    let mut old: Vec<Object> = [1, 2, 4, 5].map(|n| node(n, n as i32 * 1_000_000, 0)).into();
    old.push(way(1, &[("highway", "residential")], &[1, 2, 3, 4, 5]));
    let drawn = |name: &str| {
        let store = Store::open(&dir_of(name)).unwrap();
        let at = |lon: i32| {
            let at = World::from(Pos { lon: 61_000_000 + lon, lat: 496_000_000 });
            tiles::read(&store, TileId { z: 15, x: at.x >> 17, y: at.y >> 17 }).unwrap().is_some()
        };
        [1_500_000, 3_000_000, 4_500_000].map(at)
    };
    compare_states("gap", &old, &[]);
    assert_eq!(drawn("gap"), [true, false, true]);
    compare_states("gap-closed", &old, &[node(3, 3_000_000, 0)]);
    assert_eq!(drawn("gap-closed"), [true, true, true]);
}

#[test]
fn the_parts_of_a_road_can_change_places() {
    // (node 10 isn't known)
    let road = &[("highway", "residential")];
    compare_ways("parts-swapped", road, &[1, 2, 10, 1, 3], &[1, 3, 10, 1, 2]);
    compare_ways("part-turned", road, &[1, 2, 10, 1, 3], &[2, 1, 10, 1, 3]);
    // both parts come from the right and end in the same place. One of them starts further away now
    let mut old = vec![node(1, 400_000, 0), node(2, 300_000, 100), node(3, 0, 0)];
    old.extend([node(4, 500_000, 0), node(5, 300_000, -30_000), way(1, road, &[1, 2, 3, 10, 4, 5, 3])]);
    compare_states("part-longer", &old, &[node(1, 600_000, 0)]);
    compare_ways("part-gone", road, &[1, 2, 10, 1, 3, 10, 4, 5], &[1, 3, 10, 5, 4]);
}

#[test]
fn a_point_that_nobody_knew_is_taken_when_a_minute_has_it() {
    let region = Region::parse("x\n1\n 6 49\n 7 49\n 7 50\n 6 50\nEND\nEND\n").unwrap();
    let mut store = Store::open(&dir("unknown".into())).unwrap();
    let road = |id, nodes: &[i64]| Change::Set(way(id, &[("highway", "residential")], nodes));
    apply(&mut store, vec![Change::Set(node(1, 0, 0)), road(1, &[1, 2])]).unwrap();
    // both outside of the region
    let far = [2, 3].map(|id| Change::Set(node(id, 20_000_000, 0)));
    let taken = |minutes: &[&[Change]]| {
        let mut picked = Picked::new(&store, &region);
        minutes.iter().for_each(|minute| picked.add(minute.to_vec()).unwrap());
        picked.finish()
    };
    assert_eq!(taken(&[&far]), far[..1]);
    // the road has another end now, or is gone
    assert_eq!(taken(&[&[road(1, &[1, 3])], &far]), [far[1].clone(), road(1, &[1, 3])]);
    let gone = Change::Delete(ObjId { kind: Kind::Way, id: 1 });
    assert_eq!(taken(&[&[road(1, &[1, 3])], std::slice::from_ref(&gone), &far]), [gone]);
}

/// Only what is drawn is looked at: the tiles would take all the memory there is if the limit didn't work.
#[test]
fn a_mistake_as_large_as_a_continent_isnt_drawn() {
    let corner = |id, lon: i32, lat: i32| {
        let pos = Pos { lon: lon * 10_000_000, lat: lat * 10_000_000 };
        Object::Node(Node { id, version: 1, pos, tags: Tags::default() })
    };
    let mut objects = vec![corner(1, 0, 0), corner(2, 60, 0), corner(3, 60, 60), corner(4, 0, 60)];
    objects.extend([corner(5, 59, 0), corner(6, 10, 0), corner(7, 10, 10), corner(8, 0, 10)]);
    let road = &[("highway", "motorway")];
    // from one end to the other again and again, in one piece and in many: node 99 isn't known
    let there_and_back: Vec<i64> = (0..300).flat_map(|_| [1, 2]).collect();
    let in_pieces: Vec<i64> = (0..600).flat_map(|_| [1, 2, 99]).collect();
    objects.extend([
        way(1, FOREST, &[1, 2, 3, 4, 1]),
        // it crosses itself: one half turns to the left, the other one to the right
        way(2, FOREST, &[1, 3, 4, 5, 1]),
        way(3, road, &there_and_back),
        way(4, road, &in_pieces),
        way(5, &[], &[1, 2, 3, 4, 1]),
        // large, but there are such things
        way(6, FOREST, &[1, 6, 7, 8, 1]),
        way(7, road, &[1, 2]),
    ]);
    objects.push(forest_of(&[5]));
    // nearly all of it is a hole, but one whose halves turn against each other: simplified it has no area, and goes
    objects.extend([corner(11, -46, -31), corner(12, 46, -31), corner(13, 46, 31), corner(14, -46, 31)]);
    objects.extend([corner(15, 0, -30), corner(16, 45, -30), corner(17, 45, 30), corner(18, 0, 30)]);
    objects.extend([corner(19, -45, 30), corner(20, -45, -30)]);
    let kink = Pos { lon: 450_000_001, lat: 0 };
    objects.push(Object::Node(Node { id: 21, version: 1, pos: kink, tags: Tags::default() }));
    objects.push(way(8, &[], &[11, 12, 13, 14, 11]));
    objects.push(way(9, &[], &[15, 16, 21, 17, 18, 15, 20, 19, 18, 15]));
    let Object::Relation(mut with_hole) = forest_of(&[8, 9]) else { panic!() };
    with_hole.id += 1;
    objects.push(Object::Relation(with_hole));
    let mut store = Store::open(&dir("too-large".into())).unwrap();
    apply(&mut store, objects.iter().cloned().map(Change::Set).collect()).unwrap();
    let mut reader = Reader::new(&store, tiles::context());
    let mut is_drawn = |id| !reader.draw(id).unwrap().is_empty();
    let ways = [1, 2, 3, 4, 6, 7].map(|id| is_drawn(ObjId { kind: Kind::Way, id }));
    assert_eq!(ways, [false, false, false, false, true, true]);
    let relations = objects.iter().map(Object::id).filter(|id| id.kind == Kind::Relation);
    assert_eq!(relations.map(is_drawn).collect::<Vec<_>>(), [false, false]);
    assert_eq!(reader.too_large.len(), 6);
    assert_eq!(store.way(1).unwrap().map(|w| w.nodes.len()), Some(5), "the store has it all the same");
}

#[test]
fn a_part_far_away_changes_nothing_here() {
    // an area of two parts, 10 km apart, the first one with a spike. The second one goes away
    let mut old = vec![node(1, 0, 0), node(2, 9_000, 0), node(3, 9_000, 9_000), node(4, 15_000, 12_000)];
    old.extend([node(5, 0, 9_000), node(6, 1_400_000, 0), node(7, 1_409_000, 0), node(8, 1_409_000, 9_000)]);
    old.extend([way(1, &[], &[1, 2, 3, 4, 3, 5, 1]), way(2, &[], &[6, 7, 8, 6]), forest_of(&[1, 2])]);
    compare_states("far-part", &old, &[forest_of(&[1])]);
}

#[test]
fn a_far_end_can_make_the_whole_thing_large_enough() {
    // a strip of 30 pixels at zoom 12, on both sides of a tile's edge, with a little less than the four square
    // pixels a forest needs. Its last three pixels on the right grow, too far away for the tile on the left to
    // have an edge that changes: it shows the strip now all the same. The forest has a second, large part, which
    // is why all of it is drawn from zoom 7 on, before and after
    let (left, right) = (523_437 - 51_500, 523_437 + 51_500);
    let mut old = vec![node(1, left, 0), node(2, right, 0), node(3, right, 285), node(4, left, 285)];
    old.push(node(5, right - 10_300, 285));
    old.extend([node(6, 0, 900_000), node(7, 900_000, 900_000), node(8, 0, 1_800_000)]);
    old.extend([way(1, &[], &[1, 2, 3, 5, 4, 1]), way(2, &[], &[6, 7, 8, 6]), forest_of(&[1, 2])]);
    compare_states("far-end", &old, &[node(3, right, 4_000)]);
}

#[test]
fn a_tile_in_the_middle_of_a_change_has_none_of_its_edges() {
    // a forest of seven by seven tiles of zoom 15: it is planted, and then a corner of it is felled
    let mut old = vec![node(1, 0, 0), node(2, 800_000, 0), node(3, 800_000, 500_000), node(4, 0, 500_000)];
    old.push(node(5, 100, 100));
    compare_states("planted", &old, &[way(1, FOREST, &[1, 2, 3, 4, 1])]);
    old.push(way(1, FOREST, &[1, 2, 3, 4, 1]));
    compare_states("felled", &old, &[way(1, FOREST, &[1, 2, 5, 4, 1])]);
}

/// A rebuild reads as far as an update does, so comparing the two doesn't show if both stop too early.
#[test]
fn a_tile_has_the_names_from_beyond_its_edge() {
    // tile 16,940 of zoom 15 starts here, and a pixel is 429 of OSM's units there
    let (edge, lat) = (83_984, 5_000);
    let (cafe, lake) = (edge - 6 * 429, edge - 100 * 429);
    let inside = World::from(Pos { lon: 61_000_000 + edge + 100, lat: 496_000_000 + lat });
    let tile = TileId { z: 15, x: inside.x >> 17, y: inside.y >> 17 };
    assert_eq!(tile.x, 16_940);
    let mut named = node(1, cafe, lat);
    if let Object::Node(n) = &mut named {
        n.tags = tags(&[("amenity", "cafe"), ("name", "Six pixels away")]);
    }
    let mut objects = vec![named];
    objects.extend(
        [(2, 0, 0), (3, 4_000, 0), (4, 4_000, 4_000), (5, 0, 4_000)]
            .map(|(id, x, y)| node(id, lake + x, lat + y)),
    );
    objects.push(way(1, &[("natural", "water"), ("name", "A hundred away")], &[2, 3, 4, 5, 2]));
    let state = objects.into_iter().map(|o| (o.id(), o)).collect();
    let store = rebuilt(&state, "names".into(), true);
    let data = tiles::read(&store, tile).unwrap().unwrap_or_default();
    for name in ["Six pixels away", "A hundred away"] {
        assert!(data.windows(name.len()).any(|w| w == name.as_bytes()), "{name} is missing");
    }
}

#[test]
fn where_a_ring_starts_is_no_change() {
    // half of the inner ring is outside of the outer one, an L: a mistake, but then too the start doesn't matter
    let mut old = vec![node(1, 0, 0), node(2, 20_000, 0), node(3, 20_000, 20_000), node(4, 40_000, 20_000)];
    old.extend([node(5, 40_000, 30_000), node(6, 0, 30_000)]);
    old.extend((0..10).map(|n| node(10 + n, 10_000 + n as i32 * 900, 5_000 + n as i32 * 10)));
    old.extend((0..10).map(|n| node(20 + n, 30_000 - n as i32 * 900, 9_000 + n as i32 * 10)));
    let ring = |from: i64| (0..=20).map(|n| 10 + (from + n) % 20).collect::<Vec<_>>();
    old.extend([way(1, &[], &[1, 2, 3, 4, 5, 6, 1]), way(2, &[], &ring(0)), forest_of(&[1, 2])]);
    for from in [5, 10, 15] {
        compare_states("ring-start", &old, &[way(2, &[], &ring(from))]);
    }
}

#[test]
fn a_change_says_what_was_there_before() {
    let at = dir("before".to_owned());
    let mut store = Store::open(&at).unwrap();
    let node =
        |id, lon| Object::Node(Node { id, version: 0, pos: Pos { lon, lat: 5 }, tags: Tags::default() });
    let way = Way { id: 9, version: 1, tags: Tags::default(), nodes: vec![(1, None), (2, None)] };
    let first = vec![Change::Set(node(1, 10)), Change::Set(node(2, 20)), Change::Set(Object::Way(way))];
    apply(&mut store, first).unwrap();
    let old = store.get(ObjId { kind: Kind::Way, id: 9 }).unwrap();
    // only the node is in the change, but it is the way that looks different now
    let delta = apply(&mut store, vec![Change::Set(node(1, 11))]).unwrap();
    assert_eq!(delta.before, BTreeMap::from([(ObjId { kind: Kind::Way, id: 9 }, old)]));
    let Some(Object::Way(way)) = store.get(ObjId { kind: Kind::Way, id: 9 }).unwrap() else { panic!() };
    assert_eq!(way.nodes[0], (1, Some(Pos { lon: 11, lat: 5 })));
    let _ = std::fs::remove_dir_all(at);
}
