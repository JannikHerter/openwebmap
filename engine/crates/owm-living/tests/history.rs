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
        for step in 0..12 {
            let mut changes = Vec::new();
            for _ in 0..1 + random.below(30) {
                if random.below(4) == 0 {
                    let id = random.id();
                    state.remove(&id);
                    changes.push(Change::Delete(id));
                } else {
                    let object = random.object();
                    state.insert(object.id(), object.clone());
                    changes.push(Change::Set(object));
                }
            }
            let delta = apply(&mut store, changes).unwrap();
            places::update(&mut store, &delta).unwrap();
            if map {
                let result = tiles::update(&mut store, None, &delta, MIN_ZOOM).unwrap();
                drawn += result.tiles;
                changed += result.changed;
            }
            store.kv.commit().unwrap();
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
    compare_histories(100..130, true);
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
