//! The rule everything rests on: a store that took changes is equal, byte by byte, to one built from
//! nothing. Random edits, of the kinds that are hard: nodes shared by ways, moved, untagged, deleted while a
//! way still has them, ways that come before their nodes, relations of relations.

use std::collections::BTreeMap;
use std::path::PathBuf;

use owm_living::apply::apply;
use owm_living::build::build_from;
use owm_living::draw::MAX_ZOOM;
use owm_living::far;
use owm_living::kv::{Key, Section};
use owm_living::model::{Kind, Member, Node, ObjId, Object, Pos, Relation, Tags, Way};
use owm_living::osc::Change;
use owm_living::pbf::Header;
use owm_living::places;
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

    /// Mostly close together, sometimes far away: ways of every size.
    fn pos(&mut self) -> Pos {
        if self.map {
            let spread = [5_000, 20_000, 200_000][self.below(3) as usize];
            let mut at = || self.below(spread) as i32 - spread as i32 / 2;
            return Pos { lon: 61_000_000 + at(), lat: 496_000_000 + at() };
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
                Object::Node(Node { id, version, pos: self.pos(), tags: self.tags(Kind::Node) })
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
            Object::Node(node) => node.pos = self.pos(),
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
            Object::Relation(relation) if relation.members.len() > 1 => relation.members.rotate_left(1),
            Object::Relation(relation) => relation.tags = self.tags(Kind::Relation),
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

fn dir(name: String) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("owm-living-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

/// All of them.
const MIN_ZOOM: u8 = 0;

/// A store of `state`, built from nothing.
fn rebuilt(state: &BTreeMap<ObjId, Object>, name: String, map: bool) -> Store {
    let read = |wanted: &[Kind], each: &mut dyn FnMut(Object)| {
        state.values().filter(|o| wanted.contains(&o.id().kind)).for_each(|o| each(o.clone()));
        Ok(Header::default())
    };
    let dir = dir(name);
    let mut store = Store { kv: build_from(read, &dir, 3).unwrap() };
    places::build(&mut store).unwrap();
    if map {
        far::build(&mut store, tiles::context()).unwrap();
        tiles::build(&mut store, None, MIN_ZOOM..=MAX_ZOOM).unwrap();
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
            let mut take = |store: &mut Store| {
                let delta = apply(store, changes.clone()).unwrap();
                places::update(store, &delta).unwrap();
                if map {
                    let result = tiles::update(store, None, &delta, MIN_ZOOM).unwrap();
                    drawn += result.tiles;
                    changed += result.changed;
                }
            };
            if !map {
                // it stops before the commit: nothing of it is there, and it can be taken again
                let was = store.kv.keys();
                take(&mut store);
                store = Store::open(&at).unwrap();
                assert!(store.kv.keys() == was, "seed {seed}, step {step}: half a change is there");
            }
            take(&mut store);
            store.kv.commit().unwrap();
            if !map {
                // the same changes a second time are none
                take(&mut store);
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

/// Two states of a way one after the other, and the comparison with a rebuild of the second.
fn compare_ways(name: &str, tags: &[(&str, &str)], old: &[i64], new: &[i64]) {
    let at = |n: i64| Pos {
        lon: 61_000_000 + (n * 7919 % 97) as i32 * 200,
        lat: 496_000_000 + (n * 3571 % 89) as i32 * 150,
    };
    let mut state: BTreeMap<ObjId, Object> = (1..=9)
        .map(|id| Object::Node(Node { id, version: 1, pos: at(id), tags: Tags::default() }))
        .map(|node| (node.id(), node))
        .collect();
    let dir = dir(name.to_owned());
    let mut store = Store::open(&dir).unwrap();
    let mut changes: Vec<Change> = state.values().cloned().map(Change::Set).collect();
    for (version, nodes) in [old, new].into_iter().enumerate() {
        let tags = Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
        let nodes = nodes.iter().map(|n| (*n, None)).collect();
        let way = Object::Way(Way { id: 1, version: version as u32 + 1, tags, nodes });
        state.insert(way.id(), way.clone());
        changes.push(Change::Set(way));
        let delta = apply(&mut store, std::mem::take(&mut changes)).unwrap();
        places::update(&mut store, &delta).unwrap();
        tiles::update(&mut store, None, &delta, MIN_ZOOM).unwrap();
        store.kv.commit().unwrap();
    }
    let result = compare(&store, &rebuilt(&state, format!("{name}-clean"), true)).unwrap();
    assert!(result.different.is_empty(), "{name}: {} blocks differ", result.different.len());
}

#[test]
fn a_spike_that_goes_away_is_a_change() {
    // seen in Luxembourg, way 457990378 in December 2026: there and back again encloses nothing, but it is drawn
    let forest = [("landuse", "forest")];
    compare_ways("spike", &forest, &[1, 2, 3, 4, 3, 5, 1], &[1, 2, 3, 5, 1]);
    compare_ways("new-spike", &forest, &[1, 2, 3, 5, 1], &[1, 2, 3, 4, 3, 5, 1]);
}

#[test]
fn the_same_edges_in_another_order_are_a_change() {
    // two loops that meet in node 1, the second one the other way round
    let loops =
        [&[1, 2, 3, 1, 4, 5, 1][..], &[1, 2, 3, 1, 5, 4, 1], &[1, 4, 5, 1, 2, 3, 1], &[3, 1, 4, 5, 1, 2, 3]];
    for tags in [("landuse", "forest"), ("highway", "residential")] {
        for new in &loops[1..] {
            compare_ways("loops", &[tags], loops[0], new);
        }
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
