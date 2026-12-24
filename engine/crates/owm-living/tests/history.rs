//! The rule everything rests on: a store that took changes is equal, byte by byte, to one built from
//! nothing. Random edits, of the kinds that are hard: nodes shared by ways, moved, untagged, deleted while a
//! way still has them, ways that come before their nodes, relations of relations.

use std::collections::BTreeMap;
use std::path::PathBuf;

use owm_living::apply::apply;
use owm_living::build::build_from;
use owm_living::model::{Kind, Member, Node, ObjId, Object, Pos, Relation, Tags, Way};
use owm_living::osc::Change;
use owm_living::pbf::Header;
use owm_living::store::{Store, compare};

struct Random(u64);

impl Random {
    fn below(&mut self, max: u64) -> u64 {
        // splitmix64: the same edits on every run
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ z >> 30).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ z >> 27).wrapping_mul(0x94d0_49bb_1331_11eb);
        (z ^ z >> 31) % max
    }

    fn tags(&mut self) -> Tags {
        let n = [0, 0, 1, 2][self.below(4) as usize];
        Tags::new((0..n).map(|_| (format!("k{}", self.below(4)), format!("v{}", self.below(4)))).collect())
    }

    /// Mostly close together, sometimes far away: ways of every size.
    fn pos(&mut self) -> Pos {
        let spread = [20_000, 20_000, 2_000_000, 1_700_000_000][self.below(4) as usize];
        let mut at = || self.below(spread) as i32 - spread as i32 / 2;
        Pos { lon: 61_000_000 + at(), lat: at() / 2 }
    }

    fn object(&mut self) -> Object {
        let version = 1 + self.below(5) as u32;
        match self.below(6) {
            0..3 => {
                let id = 1 + self.below(60) as i64;
                Object::Node(Node { id, version, pos: self.pos(), tags: self.tags() })
            }
            3..5 => {
                let first = 1 + self.below(60) as i64;
                let nodes = (0..self.below(6)).map(|i| (first + (i * self.below(3)) as i64, None)).collect();
                Object::Way(Way { id: 1 + self.below(25) as i64 * 700, version, tags: self.tags(), nodes })
            }
            _ => {
                let members = (0..self.below(5))
                    .map(|_| Member { object: self.id(), role: format!("r{}", self.below(3)) })
                    .collect();
                let id = 1 + self.below(10) as i64 * 30;
                Object::Relation(Relation { id, version, tags: self.tags(), members })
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

/// A store of `state`, built from nothing.
fn rebuilt(state: &BTreeMap<ObjId, Object>, name: String) -> Store {
    let read = |wanted: &[Kind], each: &mut dyn FnMut(Object)| {
        state.values().filter(|o| wanted.contains(&o.id().kind)).for_each(|o| each(o.clone()));
        Ok(Header::default())
    };
    let dir = dir(name);
    Store { kv: build_from(read, &dir, 3).unwrap() }
}

#[test]
fn any_history_ends_in_the_same_store_as_a_rebuild() {
    for seed in 0..40 {
        let mut random = Random(seed);
        let mut state: BTreeMap<ObjId, Object> = BTreeMap::new();
        let at = dir(format!("history-{seed}"));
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
            apply(&mut store, changes).unwrap();
            store.kv.commit().unwrap();
            let clean = rebuilt(&state, format!("clean-{seed}"));
            let result = compare(&store, &clean).unwrap();
            assert!(result.different.is_empty(), "seed {seed}, step {step}: {:?}", result.different);
        }
        let _ = std::fs::remove_dir_all(at);
        let _ = std::fs::remove_dir_all(dir(format!("clean-{seed}")));
    }
}

#[test]
fn a_change_says_what_was_there_before() {
    let at = dir("before".to_owned());
    let mut store = Store::open(&at).unwrap();
    let node = |id, lon| Object::Node(Node { id, version: 0, pos: Pos { lon, lat: 5 }, tags: Tags::default() });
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
