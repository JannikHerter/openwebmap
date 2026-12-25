//! What is different right now: closed roads, measured speeds, and what they do to the hierarchy. One small file
//! for everybody, made anew all the time and loaded whole, so a request for it says nothing about a trip.
//!
//! **PROVISIONAL** like the other files (version 0). Pack `live.<vehicle>`, each section with one block:
//! - `live`: when it was made ([`Frame::at`])
//! - `roads`: by block of the graph the roads about which something is known
//! - `up`, `down`: by search block its [`Changes`] by closed roads alone
//! - `up-now`, `down-now`: and the [`Changes`] from there to closed roads and speeds
//!
//! Each entry has a part of the checksum of the block it was made for. Where that isn't the block a device has,
//! the entry doesn't count: no speed ever lands on another road.
//!
//! A measured speed says little about later: it counts less the later one gets there, and nothing after an hour, as
//! with Valhalla. The hierarchy can't know when one gets where. So a route looks along two ways, the best one if all
//! speeds were as every day and the best one if they stayed as they are now, both around closed roads, and the last
//! search decides between all roads of both.

use crate::cost::Live;
use crate::data::{Data, gather};
use crate::files::{Input, Part, VERSION, get_keys, lists, put, put_keys, put_near};
use crate::states::{BlockKey, Roads};
use owm_store::{Dataset, Range, Stop, Store, Trailer, drive, retry};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

/// Milliseconds after which a measured speed says nothing any more.
pub const FADED: u32 = 3_600_000;
/// Older files aren't used, in milliseconds.
pub const OLD: u64 = 600_000;

/// A speed in one byte: the share of the speed on a free road, in steps of about 3 %. 0 = closed.
///
/// (A byte for everybody's speeds, whatever a road allows; which bits say who measured it isn't settled.)
pub fn to_byte(live: Live, free: u32) -> Option<u8> {
    match live {
        Live::Unknown => None,
        Live::Closed => Some(0),
        Live::Speed(s) => {
            let share = |b: &u8| (u64::from(from_share(*b, free)).abs_diff(s.into()), *b);
            (1..=SHARES).map(|b| share(&b)).min().map(|x| x.1)
        }
    }
}

pub fn from_byte(b: u8, free: u32) -> Live {
    match b {
        0 => Live::Closed,
        b => Live::Speed(from_share(b.min(SHARES), free)),
    }
}

/// 1 = a fiftieth, 50 = as fast as every day, 100 = twice as fast.
const SHARES: u8 = 100;

fn from_share(b: u8, free: u32) -> u32 {
    (free * u32::from(b) + 25) / 50
}

/// What is known about a road when one gets there after so many milliseconds. `free`: its usual speed.
pub fn later(now: Live, free: u32, ms: u32) -> Live {
    match now {
        Live::Speed(_) if ms >= FADED => Live::Unknown,
        Live::Speed(s) => {
            let (ms, all) = (u64::from(ms), u64::from(FADED));
            Live::Speed(((u64::from(s) * (all - ms) + u64::from(free) * ms) / all) as u32)
        }
        x => x,
    }
}

/// How an arc is different from every day.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Change {
    /// No search needs it: another way is as good.
    Gone,
    /// The same way for another cost.
    Cost(u32),
    /// Another way: its number in [`Changes::lists`].
    Way(u32, u32),
}

/// What is different in one block of `up` or `down`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Changes {
    /// By number of the arc.
    pub old: Vec<(u32, Change)>,
    /// Arcs that aren't there every day: the node they begin at, the depth of the node they lead to, cost, list.
    pub new: Vec<(u32, u32, u32, u32)>,
    /// The blocks a way passes through, as in `ways-up`.
    pub lists: Vec<(Vec<BlockKey>, bool)>,
}

/// Where the way of an arc is described.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Way {
    /// In the hierarchy's file, by the arc's number there.
    Usual(u32),
    /// In [`Changes::lists`].
    New(u32),
}

impl Changes {
    pub fn is_empty(&self) -> bool {
        self.old.is_empty() && self.new.is_empty()
    }

    /// `usual`: the block as it is every day. `lists`: [`Changes::lists`] as [`crate::files::put_lists`] writes them.
    pub fn to_bytes(&self, usual: &Part, lists: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        put(&mut out, self.old.len() as u32);
        put(&mut out, self.new.len() as u32);
        let mut last = 0;
        for (arc, _) in &self.old {
            put(&mut out, arc - last);
            last = *arc;
        }
        for (arc, c) in &self.old {
            let before = usual.arcs[*arc as usize].1;
            match *c {
                Change::Gone => out.push(0),
                Change::Cost(x) => {
                    out.push(1);
                    put_near(&mut out, x, before);
                }
                Change::Way(x, _) => {
                    out.push(2);
                    put_near(&mut out, x, before);
                }
            }
        }
        let mut last = 0;
        for &(node, depth, cost, _) in &self.new {
            put(&mut out, node - last);
            put(&mut out, usual.depth[node as usize] - depth - 1);
            put(&mut out, cost);
            last = node;
        }
        if !self.lists.is_empty() {
            out.extend(lists);
        }
        out
    }

    /// A block with these changes in it.
    pub fn apply(bytes: &[u8], before: &Changed) -> Option<Changed> {
        let usual = &before.part;
        let mut b = Input(bytes);
        let (old, new) = (b.count()?, b.count()?);
        let mut arc = 0u32;
        let ways = &before.ways;
        let old: Vec<u32> = (0..old)
            .map(|_| {
                arc = arc.checked_add(b.get()?)?;
                Some(arc)
            })
            .collect::<Option<_>>()?;
        let known = before.lists.len() as u32;
        let mut lists = known;
        let mut changed: HashMap<u32, Option<(u32, Way)>> = HashMap::new();
        for arc in old {
            let cost = usual.arcs.get(arc as usize)?.1;
            let kind = b.bytes(1)?[0];
            changed.insert(
                arc,
                match kind {
                    0 => None,
                    1 => Some((b.near(cost)?, ways[arc as usize])),
                    2 => {
                        lists += 1;
                        Some((b.near(cost)?, Way::New(lists - 1)))
                    }
                    _ => return None,
                },
            );
        }
        let mut more: BTreeMap<u32, Vec<(u32, u32, Way)>> = BTreeMap::new();
        let mut node = 0u32;
        for _ in 0..new {
            node = node.checked_add(b.get()?)?;
            let depth = usual.depth.get(node as usize)?.checked_sub(b.get()?.checked_add(1)?)?;
            more.entry(node).or_default().push((depth, b.get()?, Way::New(lists)));
            lists += 1;
        }
        let mut all = before.lists.clone();
        if lists > known {
            all.extend(self::lists(b.0, (lists - known) as usize)?);
        }
        let mut part = Part { arcs: Vec::new(), first: vec![0], ..usual.clone() };
        let mut new = Vec::new();
        for node in 0..usual.parent.len() {
            let arcs = usual.first[node]..usual.first[node + 1];
            let here = arcs.filter_map(|a| {
                let (depth, cost) = usual.arcs[a as usize];
                let (cost, way) = changed.get(&a).copied().unwrap_or(Some((cost, ways[a as usize])))?;
                Some((depth, cost, way))
            });
            let mut here: Vec<(u32, u32, Way)> = here.collect();
            if let Some(more) = more.get(&(node as u32)) {
                here.extend(more);
                // from far to near the top
                here.sort_by_key(|x| std::cmp::Reverse(x.0));
            }
            for (depth, cost, way) in here {
                part.arcs.push((depth, cost));
                new.push(way);
            }
            part.first.push(part.arcs.len() as u32);
        }
        Some(Changed { part, ways: new, lists: all })
    }
}

/// A search block with what is different in it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Changed {
    pub part: Part,
    /// By arc.
    pub ways: Vec<Way>,
    pub lists: Vec<(Vec<BlockKey>, bool)>,
}

impl Changed {
    /// Nothing is different yet.
    pub fn usual(part: &Part) -> Self {
        Changed {
            part: part.clone(),
            ways: (0..part.arcs.len() as u32).map(Way::Usual).collect(),
            lists: Vec::new(),
        }
    }
}

/// So much of a block's checksum is in the file.
pub fn check(crc: u32) -> u16 {
    crc as u16
}

/// By what it belongs to: the check, and its bytes.
pub type Entries<K> = BTreeMap<K, (u16, Vec<u8>)>;

/// Some entries in one block: the keys, a check and the bytes of each.
pub fn put_entries(entries: &Entries<u64>) -> Vec<u8> {
    let mut out = Vec::new();
    put_keys(&mut out, &entries.keys().copied().collect::<Vec<_>>());
    entries.values().for_each(|e| out.extend(e.0.to_le_bytes()));
    entries.values().for_each(|e| put(&mut out, e.1.len() as u32));
    entries.values().for_each(|e| out.extend(&e.1));
    out
}

fn get_entries(bytes: &[u8]) -> Option<Entries<u64>> {
    let mut b = Input(bytes);
    let keys = get_keys(&mut b)?;
    let checks = b.bytes(keys.len() * 2)?.as_chunks::<2>().0;
    let sizes: Vec<u32> = keys.iter().map(|_| b.get()).collect::<Option<_>>()?;
    let all = keys.into_iter().zip(checks).zip(sizes);
    all.map(|((k, c), n)| Some((k, (u16::from_le_bytes(*c), b.bytes(n as usize)?.to_vec())))).collect()
}

/// The roads of a block about which something is known, ascending, each with [`to_byte`].
pub fn put_roads(roads: &[(u32, u8)]) -> Vec<u8> {
    let mut out = Vec::new();
    put(&mut out, roads.len() as u32);
    let mut last = 0;
    for &(r, _) in roads {
        put(&mut out, r - last);
        last = r;
    }
    out.extend(roads.iter().map(|r| r.1));
    out
}

fn get_roads(bytes: &[u8]) -> Option<Vec<(u32, u8)>> {
    let mut b = Input(bytes);
    let n = b.count()?;
    let mut last = 0u32;
    let mut next = || {
        last = last.checked_add(b.get()?)?;
        Some(last)
    };
    let roads: Vec<u32> = (0..n).map(|_| next()).collect::<Option<_>>()?;
    Some(roads.into_iter().zip(b.bytes(n)?.iter().copied()).collect())
}

/// The sections with an entry for each block, and the ones of the graph and of the hierarchy these blocks are in.
pub const SECTIONS: [(&str, &str); 5] =
    [("roads", "roads"), ("up", "up"), ("down", "down"), ("up-now", "up"), ("down-now", "down")];

/// Which one has a search block's changes: by closed roads, or from there on by speeds too.
pub fn section(up: bool, speeds: bool) -> usize {
    1 + usize::from(!up) + 2 * usize::from(speeds)
}

/// The file, read.
#[derive(Default)]
pub struct Frame {
    /// When it was made, UTC in milliseconds.
    pub at: u64,
    /// In the order of [`SECTIONS`].
    entries: [Entries<u64>; 5],
    /// The search blocks that were looked at, by section and number.
    read: RefCell<BTreeMap<(usize, u32), Rc<Changed>>>,
}

impl Frame {
    /// `None` if it is damaged or of another version.
    pub fn new(file: &[u8]) -> Option<Self> {
        let store = Store::new(usize::MAX);
        let pack = store.open(file.len() as u64, Trailer::parse(file)?.root);
        let data = Dataset(vec![pack]);
        let mut all = retry(|s: &Store| {
            let root = s.root(pack)?;
            gather(["live"].into_iter().chain(SECTIONS.map(|x| x.0)).map(|name| {
                root.section(name).filter(|x| x.version == VERSION).ok_or(Stop::Damaged)?;
                s.block(&data, name, 0)?.ok_or(Stop::Damaged)
            }))
        });
        let load = |r: Range| {
            let from = usize::try_from(r.offset).ok()?;
            Some(file.get(from..from.checked_add(r.len)?)?.to_vec())
        };
        let (blocks, _) = drive(&store, &mut all, 0, load)?;
        let at = u64::from_le_bytes(blocks[0].get(..8)?.try_into().ok()?);
        let mut entries = blocks[1..].iter().map(|b| get_entries(b));
        let mut next = || entries.next()?;
        let entries = [next()?, next()?, next()?, next()?, next()?];
        Some(Frame { at, entries, read: RefCell::default() })
    }

    /// Whether it says something about now (UTC in milliseconds).
    pub fn fresh(&self, now: u64) -> bool {
        // clocks aren't exact: a minute ahead is fine
        now.saturating_sub(self.at) <= OLD && self.at.saturating_sub(now) <= 60_000
    }

    /// The bytes about a block, if it is the one they were made for.
    fn entry(&self, s: &Store, data: &Dataset, which: usize, key: u64) -> Result<Option<&[u8]>, Stop> {
        let Some((made_for, bytes)) = self.entries[which].get(&key) else { return Ok(None) };
        let crc = s.block_crc(data, SECTIONS[which].1, key)?;
        Ok(crc.filter(|&c| check(c) == *made_for).map(|_| &bytes[..]))
    }

    /// Whether speeds change something in a search block.
    pub fn faster(&self, up: bool, block: u32) -> bool {
        self.entries[section(up, true)].contains_key(&block.into())
    }

    /// What is known about some roads.
    pub fn news(&self, s: &Store, graph: &Dataset, roads: &Roads) -> Result<News, Stop> {
        let mut news = News::default();
        for (i, &key) in roads.keys.iter().enumerate() {
            let Some(bytes) = self.entry(s, graph, 0, key)? else { continue };
            let (first, end) = (roads.edges[i], roads.edges[i + 1]);
            for (r, b) in get_roads(bytes).ok_or(Stop::Damaged)? {
                if r >= end - first {
                    return Err(Stop::Damaged);
                }
                let free = roads.lane(first + r).speed;
                news.0.insert(first + r, (from_byte(b, free), free));
            }
        }
        Ok(news)
    }

    /// What is known about the roads of one block, as [`from_byte`] reads it.
    pub fn fast(&self, s: &Store, graph: &Dataset, key: BlockKey) -> Result<HashMap<u32, u8>, Stop> {
        let Some(bytes) = self.entry(s, graph, 0, key)? else { return Ok(HashMap::new()) };
        Ok(get_roads(bytes).ok_or(Stop::Damaged)?.into_iter().collect())
    }

    /// A search block with closed roads, and `speeds`, in it. `None` if it is as every day.
    pub fn part(
        &self,
        s: &Store,
        data: &Data,
        up: bool,
        block: u32,
        speeds: bool,
    ) -> Result<Option<Rc<Changed>>, Stop> {
        let which = section(up, speeds);
        if let Some(p) = self.read.borrow().get(&(which, block)) {
            return Ok(Some(p.clone()));
        }
        let before = if speeds { self.part(s, data, up, block, false)? } else { None };
        let Some(bytes) = self.entry(s, &data.tree, which, block.into())? else { return Ok(before) };
        let before = match before {
            Some(b) => b,
            None => Rc::new(Changed::usual(&*data.part(s, up, block)?)),
        };
        let changed = Rc::new(Changes::apply(bytes, &before).ok_or(Stop::Damaged)?);
        self.read.borrow_mut().insert((which, block), changed.clone());
        Ok(Some(changed))
    }
}

/// What is known about the roads of a search: by their number there, with their usual speed.
#[derive(Default)]
pub struct News(HashMap<u32, (Live, u32)>);

impl News {
    /// What is known about a road when one gets there after so many milliseconds.
    pub fn at(&self, road: u32, ms: u32) -> Live {
        self.0.get(&road).map_or(Live::Unknown, |&(now, free)| later(now, free, ms))
    }

    /// Whoever begins or ends on a closed road may drive there.
    pub fn open(&mut self, road: u32) {
        if self.0.get(&road).is_some_and(|x| x.0 == Live::Closed) {
            self.0.remove(&road);
        }
    }

    /// Whether a speed is known: that says less the later one gets there.
    pub fn fade(&self) -> bool {
        self.0.values().any(|x| x.0 != Live::Closed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::{Parent, put_lists};

    #[test]
    fn speeds_come_back() {
        for free in [5, 30, 50, 100, 130] {
            for s in [1, 7, 20, 49, 50, 99, 130].into_iter().filter(|&s| s <= 2 * free) {
                let b = to_byte(Live::Speed(s), free).unwrap();
                let Live::Speed(back) = from_byte(b, free) else { panic!("{s} of {free} is closed") };
                assert!(back.abs_diff(s) <= free / 100 + 1, "{s} of {free}: {back}");
            }
            assert_eq!(from_byte(to_byte(Live::Closed, free).unwrap(), free), Live::Closed);
        }
    }

    #[test]
    fn a_speed_fades_within_the_hour_and_a_closure_does_not() {
        let at = |minutes: u32| later(Live::Speed(20), 100, minutes * 60_000);
        assert_eq!([0, 30, 60].map(at), [Live::Speed(20), Live::Speed(60), Live::Unknown]);
        assert_eq!(later(Live::Closed, 100, FADED * 2), Live::Closed);
    }

    #[test]
    fn changes_are_applied_and_cut_ones_refused() {
        let usual = Part {
            above: Some(0),
            parent: vec![Parent::Above(5), Parent::Here(0), Parent::Here(1)],
            depth: vec![9, 10, 11],
            first: vec![0, 2, 3, 5],
            arcs: vec![(8, 100), (0, 90), (9, 1), (10, 700), (3, 40)],
        };
        let keys: Vec<BlockKey> = (1..10).map(|k| k << 40).collect();
        let lists: [(&[u32], bool); 3] = [(&[1, 2], true), (&[], false), (&[7], false)];
        let named = lists.map(|(l, fast)| (l.iter().map(|&b| keys[b as usize]).collect(), fast)).to_vec();
        let c = Changes {
            old: vec![(1, Change::Gone), (3, Change::Way(650, 0)), (4, Change::Cost(45))],
            new: vec![(1, 4, 77, 1), (2, 9, 5, 2)],
            lists: named.clone(),
        };
        let bytes = c.to_bytes(&usual, &put_lists(&lists, &keys));
        let before = Changed::usual(&usual);
        let got = Changes::apply(&bytes, &before).unwrap();
        assert_eq!(got.lists, named);
        assert_eq!(got.part.first, [0, 1, 3, 6]);
        assert_eq!(got.part.arcs, [(8, 100), (9, 1), (4, 77), (10, 650), (9, 5), (3, 45)]);
        let ways = [Way::Usual(0), Way::Usual(2), Way::New(1), Way::New(0), Way::New(2), Way::Usual(4)];
        assert_eq!(got.ways, ways);
        for n in 0..bytes.len() {
            assert_eq!(Changes::apply(&bytes[..n], &before), None);
        }
        // and more changes on top of these: the ways that stay are the same ones
        let more = Changes {
            old: vec![(1, Change::Gone), (3, Change::Cost(640)), (5, Change::Way(50, 0))],
            new: vec![(0, 3, 8, 1)],
            lists: named[1..].to_vec(),
        };
        let then = Changes::apply(&more.to_bytes(&got.part, &put_lists(&lists[1..], &keys)), &got).unwrap();
        assert_eq!(then.part.first, [0, 2, 3, 6]);
        assert_eq!(then.part.arcs, [(8, 100), (3, 8), (4, 77), (10, 640), (9, 5), (3, 50)]);
        let ways = [Way::Usual(0), Way::New(4), Way::New(1), Way::New(0), Way::New(2), Way::New(3)];
        assert_eq!(then.ways, ways);
        assert_eq!(then.lists, [&named[..], &named[1..]].concat());
    }

    #[test]
    fn entries_and_roads_come_back() {
        let all: Entries<u64> =
            [(0, (7, vec![1, 2])), (1 << 40, (9, vec![])), (5 << 40, (0, vec![3]))].into();
        let bytes = put_entries(&all);
        assert_eq!(get_entries(&bytes), Some(all));
        (0..bytes.len()).for_each(|n| assert_eq!(get_entries(&bytes[..n]), None));
        let roads = [(0, 0), (4, 100), (900, 50)];
        assert_eq!(get_roads(&put_roads(&roads)), Some(roads.to_vec()));
    }
}
